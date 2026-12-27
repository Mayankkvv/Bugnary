#include <iostream>
int main() {
    int s = 0;
    for (int i = 0; i < 1; i++) {
        for (int j = 1; j >= 0; j--)
            if (j == 1) s += 2;
            else s++;
        { s++; }
    }
    s--;
    std::cout << s << '\n';
}
