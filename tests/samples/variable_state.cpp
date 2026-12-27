#include <iostream>
#include <vector>
int main() {
    int x;
    int a[3];
    int b[3] = {5};
    std::vector<int> v(2, 7);
    std::vector<int> empty;
    x = 2;
    a[1] = x;
    {
        int x = 9;
        v[0] = x;
    }
    a[1] += x;
    std::cout << a[1] << ' ' << v[0];
}
