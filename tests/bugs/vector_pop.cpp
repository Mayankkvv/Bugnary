#include <iostream>
#include <vector>
using namespace std;

void undo(vector<int>& path) {
    path.pop_back();
    path.pop_back(); // Bug: remove only the most recent item.
}

int main() {
    vector<int> path;
    path.push_back(4);
    path.push_back(9);
    undo(path);
    int remaining = path.size();
    cout << remaining << '\n';
}
